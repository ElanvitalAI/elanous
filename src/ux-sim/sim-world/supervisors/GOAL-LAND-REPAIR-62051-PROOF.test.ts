import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './web-types-on-main.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { runMainTypecheckCycle } from '../../../../scripts/ci-typecheck-changed.js';

test('occupied main typecheck cycle is refused on repeated scene runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62051-'));
  const context = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  try {
    const scene = simWorldScenarios.find((item) => item.id === 'GOAL-LAND-REPAIR-62051-PROOF');
    expect(scene).toBeDefined();
    expect(await scene!.run(context)).toEqual({ ok: true });
    expect(await scene!.run(context)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('a truncated ledger remains unmeasured and is never overwritten', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-ledger-'));
  try {
    const statePath = join(root, 'ledger.json');
    writeFileSync(statePath, '{"schema":1,');
    let builds = 0;
    const result = runMainTypecheckCycle({
      cwd: root, statePath, head: () => 'e'.repeat(40), isHeadquarters: () => false,
      buildPwa: () => { builds++; return { ran: true, out: '' }; }, log: () => {},
    });
    expect(result.status).toBe('unmeasured');
    expect(result.reason).toContain('unable-to-measure:');
    expect(builds).toBe(0);
    expect(readFileSync(statePath, 'utf8')).toBe('{"schema":1,');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unknown ledger schema is not replaced or treated as a successful check', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-unknown-schema-'));
  try {
    const statePath = join(root, 'ledger.json');
    const original = '{"schema":2,"commits":{},"incidents":[]}';
    writeFileSync(statePath, original);
    let builds = 0;
    const run = () => runMainTypecheckCycle({
      cwd: root, statePath, head: () => 'f'.repeat(40), isHeadquarters: () => false,
      buildPwa: () => { builds++; return { ran: true, out: '' }; },
      runTscCmd: () => ({ ran: false, out: '', why: 'compiler unavailable' }), log: () => {},
    });
    expect(run().status).toBe('unmeasured');
    expect(run().reason).toContain('unknown schema');
    expect(builds).toBe(0);
    expect(readFileSync(statePath, 'utf8')).toBe(original);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
