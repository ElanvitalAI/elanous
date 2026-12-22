// TSC-RADIUS judge in the pregate changed-tsc gate — tsgo first, tsc confirms a red. SIM scenes on fake compilers. Literal expectations.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGate } from './ci-typecheck-changed.js';

function tree(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tsgo-first-'));
  mkdirSync(join(dir, 'node_modules/bun-types'), { recursive: true });
  mkdirSync(join(dir, 'apps/pwa/node_modules'), { recursive: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src/model.ts'), 'export const a = 1;\n');
  return dir;
}

type Out = { ran: boolean; out: string; why?: string };
function gate(answer: (compiler: 'tsgo' | 'tsc') => Out, withSlot?: NonNullable<Parameters<typeof runGate>[0]>['withSlot']) {
  const cwd = tree();
  const calls: string[] = []; const logs: string[] = []; const errors: string[] = []; const exits: number[] = [];
  try {
    runGate({
      cwd, env: { ELANOUS_TSC_AFFECTED_ROOTS: '0' },
      changedTsFiles: () => new Set(['src/model.ts']),
      requiredExportFields: () => [],
      literalUnionMembers: () => [],
      resolveTscScript: () => '/fake/typescript/bin/tsc',
      tsgoScript: '/fake/native-preview/bin/tsgo',
      withSlot,
      runTscCmd: (command) => { const c = command.includes('/fake/native-preview/bin/tsgo') ? 'tsgo' : 'tsc'; calls.push(`${c} ${/-p (\S+)/.exec(command)?.[1]}`); return answer(c); },
      log: (m) => logs.push(m), warn: () => {}, error: (m) => errors.push(m),
      exit: ((code: number) => { exits.push(code); return undefined as never; }) as never,
    });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
  return { calls, logs, errors, exits };
}

test('tsgo PASS is the verdict — tsc never starts', () => {
  const r = gate(() => ({ ran: true, out: '' }));
  expect(r.calls).toEqual(['tsgo tsconfig.gate.json', 'tsgo tsconfig.pwa-env.json']);
  expect(r.exits).toEqual([]);
  expect(r.logs).toContain('[tsc-gate] 판정 = tsgo PASS (tsconfig.gate.json)');
});

test('tsgo-only error (a diagnostic tsc does not report) → tsc confirms → PASS', () => {
  const r = gate((c) => (c === 'tsgo' ? { ran: true, out: "src/model.ts(1,7): error TS2871: This expression is always nullish.\n" } : { ran: true, out: '' }));
  expect(r.calls).toEqual(['tsgo tsconfig.gate.json', 'tsc tsconfig.gate.json', 'tsgo tsconfig.pwa-env.json', 'tsc tsconfig.pwa-env.json']);
  expect(r.exits).toEqual([]);
  expect(r.logs).toContain('[tsc-gate] tsgo FAIL (tsconfig.gate.json) → tsc 로 확정한다.');
});

test('a real error: tsgo red, tsc red → FAIL with tsc\'s diagnostics', () => {
  const r = gate(() => ({ ran: true, out: "src/model.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'.\n" }));
  expect(r.calls).toEqual(['tsgo tsconfig.gate.json', 'tsc tsconfig.gate.json', 'tsgo tsconfig.pwa-env.json', 'tsc tsconfig.pwa-env.json']);
  expect(r.exits).toEqual([1]);
  expect(r.errors.at(-1)).toBe('[tsc-gate] FAIL — 타입 에러가 있다 (범위·파일·건수는 위 [tsc-gate] FAIL 줄).');
});

test('tsgo crash / unavailable (no verdict) → tsc for that run, recorded', () => {
  const r = gate((c) => (c === 'tsgo' ? { ran: false, out: '', why: 'tsc 실행 실패 (signal=SIGSEGV code=undefined status=null)' } : { ran: true, out: '' }));
  expect(r.calls).toEqual(['tsgo tsconfig.gate.json', 'tsc tsconfig.gate.json', 'tsgo tsconfig.pwa-env.json', 'tsc tsconfig.pwa-env.json']);
  expect(r.exits).toEqual([]);
  expect(r.logs).toContain('[tsc-gate] tsgo 못 잼(tsc 실행 실패 (signal=SIGSEGV code=undefined status=null)) (tsconfig.gate.json) → tsc 로 확정한다.');
});

test('a host with no free memory costs one full slot wait, then the gate fails', () => {
  const waits: unknown[] = [];
  const r = gate(() => ({ ran: true, out: '' }), (_kind, _owner, _body, _log, _compiler, wait) => { waits.push(wait); return { refused: 'no-free-slot: mem available 13 GB' }; });
  expect(waits[0]).toBe('required');
  expect(waits.length).toBeGreaterThan(1);
  expect(waits.slice(1).every((w) => w === 0)).toBe(true);
  expect([r.calls, r.exits]).toEqual([[], [1]]);
});

test('whole-repository promotion: the base baseline is read lazily with tsgo — a tsgo PASS never runs a tsc base (12-04 900 s timeouts)', () => {
  const cwd = tree();
  const calls: string[] = []; const baselines: string[] = []; const exits: number[] = [];
  try {
    runGate({
      cwd, env: {},
      changedTsFiles: () => new Set(['src/model.ts']),
      requiredExportFields: () => [{ typeName: 'Model', fieldName: 'required' }],
      literalUnionMembers: () => [],
      resolveTscScript: () => '/fake/typescript/bin/tsc',
      tsgoScript: '/fake/native-preview/bin/tsgo',
      readBaselineDiagnostics: (_base, command) => { baselines.push(command.includes('/fake/native-preview/bin/tsgo') ? 'tsgo' : 'tsc'); return { diagnostics: [] }; },
      runTscCmd: (command) => { calls.push(command.includes('/fake/native-preview/bin/tsgo') ? 'tsgo' : 'tsc'); return { ran: true, out: '' }; },
      log: () => {}, warn: () => {}, error: () => {},
      exit: ((code: number) => { exits.push(code); return undefined as never; }) as never,
    });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
  expect(calls).toEqual(['tsgo', 'tsgo', 'tsgo']);
  expect(baselines).toEqual(['tsgo', 'tsgo', 'tsgo']);
  expect(exits).toEqual([]);
});

test('tsc-only error (tsgo misses it) → the gate passes on tsgo; the daily main full-tsc safety net is the catch', () => {
  const r = gate((c) => (c === 'tsc' ? { ran: true, out: "src/model.ts(1,7): error TS2345: Argument of type 'x' is not assignable.\n" } : { ran: true, out: '' }));
  expect(r.calls).toEqual(['tsgo tsconfig.gate.json', 'tsgo tsconfig.pwa-env.json']);
  expect(r.exits).toEqual([]);
});
