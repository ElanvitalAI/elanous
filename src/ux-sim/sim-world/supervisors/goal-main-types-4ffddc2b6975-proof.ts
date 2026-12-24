import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readResourceLedgerKinds } from '../../../resource-ledger/kind-reader.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-4FFDDC2B6975-PROOF',
  title: 'Ledger kind reader test has safe event narrowing',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const file = join(root, 'src/resource-ledger/kind-reader.test.ts');
    const source = readFileSync(file, 'utf8');
    const check = (name: string) => spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', name], { cwd: root, encoding: 'utf8', timeout: 180000 });
    const current = check(file);
    if (current.error || current.signal || (current.status !== 0 && current.status !== 2 && current.status !== 1)) return { ok: false, diff: `Compiler failed: ${current.error} ${current.signal} ${current.stderr}` };
    const targetErrors = current.stdout.split('\n').filter(line => line.includes('kind-reader.test.ts('));
    if (targetErrors.length) return { ok: false, diff: targetErrors.join('\n') };
    const fixed = "const lastOfId = { name: 'last-of-id', key: (row: import('./resource-ledger.js').ResourceLedgerEvent) => row.event === 'llm-override' && row.id !== 'skip' ? row.id : null };";
    const old = "const lastOfId = { name: 'last-of-id', key: (row: { event: string }) => (row as { id?: string }).id === 'skip' ? null : (row as { id: string }).id };";
    if (!source.includes(fixed)) return { ok: false, diff: 'Cannot restore the original unsafe callback' };
    const scratch = join(ctx.universeRoot, 'checkout');
    const ledgerDir = join(scratch, 'src/resource-ledger');
    mkdirSync(ledgerDir, { recursive: true });
    symlinkSync(join(root, 'node_modules'), join(scratch, 'node_modules'), 'dir');
    symlinkSync(join(root, 'scripts'), join(scratch, 'scripts'), 'dir');
    for (const name of readdirSync(join(root, 'src'))) if (name !== 'resource-ledger') symlinkSync(join(root, 'src', name), join(scratch, 'src', name));
    for (const name of readdirSync(join(root, 'src/resource-ledger'))) if (name !== 'kind-reader.test.ts') symlinkSync(join(root, 'src/resource-ledger', name), join(ledgerDir, name));
    const brokenFile = join(ledgerDir, 'kind-reader.test.ts');
    writeFileSync(brokenFile, source.replace(fixed, old));
    const broken = check(brokenFile);
    if (broken.error || broken.signal || !broken.stdout.split('\n').some(line => line.includes('kind-reader.test.ts(') && line.includes("error TS2352: Conversion of type '{ event: string; }' to type '{ id: string; }'"))) return { ok: false, diff: `Original TS2352 not reproduced: ${broken.status} ${broken.signal} ${broken.error} ${broken.stdout} ${broken.stderr}` };
    const ledger = join(ctx.universeRoot, 'events.jsonl');
    writeFileSync(ledger, '{"event":"llm-override","at":"2026-12-23T00:00:00.000Z","by":"OP","op":"clear","id":"a","why":"test"}\n');
    const rows = readResourceLedgerKinds(['llm-override', 'llm-state'], ledger);
    if (rows.length !== 1 || rows[0]?.event !== 'llm-override' || rows[0].id !== 'a') return { ok: false, diff: 'Expected one override with id a' };
    ctx.recorder.event('ledger-type-recovery', { targetDiagnostics: 0, originalError: 2352, id: 'a' });
    return { ok: true };
  },
}];
