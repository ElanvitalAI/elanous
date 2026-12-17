import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGate } from '../../../../scripts/ci-typecheck-changed.js';
import type { SimWorldScenario } from '../types.js';

// SMART-RECEIPT §4.9, Dec 7: adding a required export field promoted the PR
// to a full check with 1,364 inherited diagnostics.
const debt = Array.from({ length: 1364 }, (_, i) => ({
  file: 'src/consumer.ts', code: 'TS2322',
  line: `src/consumer.ts(${i + 1},1): error TS2322: Inherited mismatch ${i}`,
}));
const added = 'src/consumer.ts(1365,1): error TS2322: New consumer mismatch';

function replay(cwd: string, mode: 'inherited' | 'injected' | 'denied') {
  const calls: string[] = [];
  const errors: string[] = [];
  const exits: number[] = [];
  const tsgo = join(cwd, 'bin/tsgo');
  function record(command: string, side: string) {
    const config = command.split(' -p ')[1];
    calls.push(`${command.includes(tsgo) ? 'tsgo' : 'tsc'} ${side} ${config}`);
    return config === 'tsconfig.gate.json';
  }
  runGate({
    cwd, env: { NODE_ENV: 'test' },
    changedTsFiles: () => mode === 'denied'
      ? { files: new Set<string>(), base: '', baseSource: 'merge-base', failures: [{ command: 'git diff', why: 'Permission denied' }] }
      : new Set(['src/model.ts']),
    requiredExportFields: () => [{ typeName: 'Model', fieldName: 'required' }],
    literalUnionMembers: () => [],
    resolveTscScript: () => join(cwd, 'bin/tsc'), tsgoScript: tsgo,
    readBaselineDiagnostics: (_, command) => ({ diagnostics: record(command, 'base') ? debt : [] }),
    runTscCmd(command) {
      const rows = record(command, 'head') ? debt.map(d => d.line) : [];
      if (rows.length && mode === 'injected') rows.push(added);
      return { ran: true, out: rows.join('\n') };
    },
    log() {}, warn() {}, error: message => errors.push(message),
    exit(code) { exits.push(code); return undefined as never; },
  });
  return { calls, errors, exits };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-TSC-PROMOTION-TSGO-DELTA',
  title: 'Promotion skips tsc for inherited tsgo diagnostics and confirms new errors',
  async run(ctx) {
    const cwd = ctx.universeRoot;
    for (const dir of ['src', 'node_modules/bun-types', 'apps/pwa/node_modules']) mkdirSync(join(cwd, dir), { recursive: true });
    writeFileSync(join(cwd, 'src/model.ts'), 'export interface Model { required: string }\n');
    const clean = replay(cwd, 'inherited');
    const red = replay(cwd, 'injected');
    const denied = replay(cwd, 'denied');
    ctx.recorder.event('promotion', { clean, red, denied });
    assert.deepEqual(clean.calls, [
      'tsgo head tsconfig.gate.json', 'tsgo base tsconfig.gate.json',
      'tsgo head apps/pwa/tsconfig.json', 'tsgo base apps/pwa/tsconfig.json',
      'tsgo head tsconfig.pwa-env.json', 'tsgo base tsconfig.pwa-env.json',
    ]);
    assert.deepEqual(clean.errors, []);
    assert.deepEqual(clean.exits, []);
    assert.deepEqual(red.calls.filter(call => call.startsWith('tsc ')), ['tsc base tsconfig.gate.json', 'tsc head tsconfig.gate.json']);
    assert.deepEqual(red.exits, [1]);
    assert.deepEqual(red.errors.filter(line => line.includes('TS2322')), ['  src/consumer.ts(1365,1): error TS2322: New consumer mismatch']);
    assert.deepEqual(denied.calls, []);
    assert.deepEqual(denied.exits, [1]);
    assert.ok(denied.errors.includes('  git diff: Permission denied'));
    return { ok: true, reason: 'Inherited diagnostics skipped tsc. One new consumer error triggered confirmation and failed promotion.' };
  },
}];
